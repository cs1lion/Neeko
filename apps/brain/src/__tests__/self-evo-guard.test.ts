import { describe, expect, it } from 'vitest';
import {
  SelfEvoFuseConfigSchema,
  SelfEvoRunRecordSchema,
  SelfEvoSignalSourceSchema,
  SelfEvoStateSchema,
  SelfEvoTriggerInputSchema,
  canTransitionSelfEvoState,
  type SelfEvoSignalSource,
  type SelfEvoState,
  type SelfEvoTrustLevel,
} from '@neeko/protocol';
import {
  IMMUTABLE_SECURITY_CORE_RULES,
  assertSelfEvoDiffAllowed,
  classifySelfEvoTier,
  evaluateTaintFirewall,
  findProtectedSecurityCoreHits,
  normalizeRepoPath,
} from '../self-evo-guard.js';

describe('Wave 3 · Slice 3A — Self-Evolution Protocol & State Machine', () => {
  const allStates: readonly SelfEvoState[] = SelfEvoStateSchema.options;

  it('allows only exact forward transitions and ABORTED from non-terminal states', () => {
    const allowedPairs = new Set<string>([
      'DETECTED->PROPOSED',
      'DETECTED->ABORTED',
      'PROPOSED->DEV_RUNNING',
      'PROPOSED->ABORTED',
      'DEV_RUNNING->PR_OPEN',
      'DEV_RUNNING->ABORTED',
      'PR_OPEN->MERGED',
      'PR_OPEN->ABORTED',
      'MERGED->DEPLOYED_VERIFIED',
      'MERGED->ABORTED',
    ]);

    for (const from of allStates) {
      for (const to of allStates) {
        const expected = allowedPairs.has(`${from}->${to}`);
        expect(canTransitionSelfEvoState(from, to), `${from} -> ${to}`).toBe(expected);
      }
    }
  });

  it('forbids skipping PR_OPEN and forbids any transition out of terminal states', () => {
    expect(canTransitionSelfEvoState('DEV_RUNNING', 'MERGED')).toBe(false);
    expect(canTransitionSelfEvoState('PROPOSED', 'PR_OPEN')).toBe(false);
    expect(canTransitionSelfEvoState('DETECTED', 'DEPLOYED_VERIFIED')).toBe(false);

    for (const target of allStates) {
      expect(canTransitionSelfEvoState('DEPLOYED_VERIFIED', target)).toBe(false);
      expect(canTransitionSelfEvoState('ABORTED', target)).toBe(false);
    }
  });

  it('validates SelfEvoFuseConfigSchema defaults and positive bounds', () => {
    const parsed = SelfEvoFuseConfigSchema.parse({
      perRunMaxUsdMicros: 2_000_000,
      dailyMaxUsdMicros: 10_000_000,
    });
    expect(parsed.maxConcurrentSelfDev).toBe(1);
    expect(parsed.maxOpenPrs).toBe(2);
    expect(parsed.failureCooldownMs).toBe(30 * 60_000);

    expect(() =>
      SelfEvoFuseConfigSchema.parse({
        perRunMaxUsdMicros: 0,
        dailyMaxUsdMicros: 10_000_000,
      }),
    ).toThrow();

    expect(() =>
      SelfEvoFuseConfigSchema.parse({
        perRunMaxUsdMicros: 1_000_000,
        dailyMaxUsdMicros: -1,
      }),
    ).toThrow();
  });

  it('validates SelfEvoTriggerInputSchema and SelfEvoRunRecordSchema', () => {
    const trigger = SelfEvoTriggerInputSchema.parse({
      source: 'telemetry_aggregate',
      trustLevel: 'system_aggregate',
      tainted: false,
      anonymized: true,
      summary: 'Elevated p95 latency in fast-mind-engine',
      metricKey: 'brain.fast_mind.p95_ms',
    });
    expect(trigger.metricKey).toBe('brain.fast_mind.p95_ms');

    expect(() =>
      SelfEvoTriggerInputSchema.parse({
        source: 'owner_instruction',
        trustLevel: 'owner_trusted',
        tainted: false,
        summary: '',
      }),
    ).toThrow();

    const record = SelfEvoRunRecordSchema.parse({
      runId: 'evo_001',
      state: 'PROPOSED',
      tier: 'L2',
      title: 'Optimize tokenizer cache',
      summary: 'Reduce repeated allocations in fts-tokenizer',
      triggerSource: 'owner_instruction',
      targetPaths: ['apps/brain/src/fts-tokenizer.ts'],
      branchName: 'self-evo/evo_001',
      worktreePath: null,
      jobId: null,
      approvalId: null,
      ownerApproved: false,
      prNumber: null,
      prUrl: null,
      costUsdMicros: 0,
      abortReason: null,
      createdAt: '2026-12-14T00:00:00.000Z',
      updatedAt: '2026-12-14T00:00:00.000Z',
      endedAt: null,
    });
    expect(record.runId).toBe('evo_001');
  });
});

describe('Wave 3 · Slice 3A — Taint Firewall', () => {
  const allSources: readonly SelfEvoSignalSource[] = SelfEvoSignalSourceSchema.options;
  const externalSources: readonly SelfEvoSignalSource[] = [
    'external_email',
    'external_web',
    'external_github',
    'mcp_payload',
    'browser_payload',
  ];
  const allTrustLevels: readonly SelfEvoTrustLevel[] = [
    'owner_trusted',
    'system_aggregate',
    'untrusted',
  ];

  it('covers all 7 signal sources in the allow/deny matrix', () => {
    expect(allSources).toHaveLength(7);

    // 1. owner_instruction: allowed ONLY when owner_trusted + tainted=false
    expect(
      evaluateTaintFirewall({
        source: 'owner_instruction',
        trustLevel: 'owner_trusted',
        tainted: false,
        summary: 'Improve docs',
      }).allowed,
    ).toBe(true);

    expect(
      evaluateTaintFirewall({
        source: 'owner_instruction',
        trustLevel: 'owner_trusted',
        tainted: true,
        summary: 'Tainted owner instruction',
      }).allowed,
    ).toBe(false);

    expect(
      evaluateTaintFirewall({
        source: 'owner_instruction',
        trustLevel: 'untrusted',
        tainted: false,
        summary: 'Untrusted owner instruction',
      }).allowed,
    ).toBe(false);

    expect(
      evaluateTaintFirewall({
        source: 'owner_instruction',
        trustLevel: 'system_aggregate',
        tainted: false,
        summary: 'Mismatched trust level',
      }).allowed,
    ).toBe(false);

    // 2. telemetry_aggregate: allowed ONLY when system_aggregate + tainted=false + anonymized=true
    expect(
      evaluateTaintFirewall({
        source: 'telemetry_aggregate',
        trustLevel: 'system_aggregate',
        tainted: false,
        anonymized: true,
        summary: 'Aggregated timeout rate increased',
        metricKey: 'mcp.timeout_rate',
      }).allowed,
    ).toBe(true);

    expect(
      evaluateTaintFirewall({
        source: 'telemetry_aggregate',
        trustLevel: 'system_aggregate',
        tainted: false,
        anonymized: false,
        summary: 'Non-anonymized telemetry',
      }).allowed,
    ).toBe(false);

    expect(
      evaluateTaintFirewall({
        source: 'telemetry_aggregate',
        trustLevel: 'system_aggregate',
        tainted: false,
        summary: 'Missing anonymized flag',
      }).allowed,
    ).toBe(false);

    expect(
      evaluateTaintFirewall({
        source: 'telemetry_aggregate',
        trustLevel: 'system_aggregate',
        tainted: true,
        anonymized: true,
        summary: 'Tainted telemetry',
      }).allowed,
    ).toBe(false);

    expect(
      evaluateTaintFirewall({
        source: 'telemetry_aggregate',
        trustLevel: 'owner_trusted',
        tainted: false,
        anonymized: true,
        summary: 'Wrong trust level for telemetry',
      }).allowed,
    ).toBe(false);

    // 3. All 5 external sources are ALWAYS blocked regardless of flags/trustLevel
    for (const source of externalSources) {
      for (const trustLevel of allTrustLevels) {
        const decision = evaluateTaintFirewall({
          source,
          trustLevel,
          tainted: false,
          anonymized: true,
          summary: `Signal from ${source}`,
        });
        expect(decision.allowed, `${source} + ${trustLevel}`).toBe(false);
      }
    }
  });
});

describe('Wave 3 · Slice 3A — Path Normalization & Traversal Protection', () => {
  it('normalizes Windows separators, leading ./, and redundant slashes', () => {
    expect(normalizeRepoPath('./apps/brain/src/security.ts')).toEqual({
      ok: true,
      normalized: 'apps/brain/src/security.ts',
    });
    expect(normalizeRepoPath('apps\\brain\\\\src\\./actions.ts')).toEqual({
      ok: true,
      normalized: 'apps/brain/src/actions.ts',
    });
    expect(normalizeRepoPath('././docs//CURRENT_STATE.md')).toEqual({
      ok: true,
      normalized: 'docs/CURRENT_STATE.md',
    });
  });

  it.each([
    ' docs/CURRENT_STATE.md',
    'docs/CURRENT_STATE.md ',
    '\tdocs/CURRENT_STATE.md',
    'docs/CURRENT_STATE.md\n',
  ])('does not trim surrounding whitespace from path identity %j', (rawPath) => {
    expect(normalizeRepoPath(rawPath).ok).toBe(false);
  });

  it('preserves legitimate interior spaces without trimming path segments', () => {
    expect(normalizeRepoPath('docs/design notes.md')).toEqual({
      ok: true,
      normalized: 'docs/design notes.md',
    });
  });

  it('rejects empty, traversal, absolute, and null-byte paths fail-closed', () => {
    const maliciousPaths = [
      '',
      '   ',
      '.',
      './',
      '../apps/brain/src/security.ts',
      'docs/../../etc/passwd',
      'docs/../apps/brain/src/security.ts',
      '/etc/passwd',
      '\\\\server\\share\\file.ts',
      'C:\\Neeko-agent-base\\apps\\brain\\src\\security.ts',
      'C:/Neeko-agent-base/docs/README.md',
      'apps/brain/src/actions.ts\0.md',
    ];

    for (const p of maliciousPaths) {
      const result = normalizeRepoPath(p);
      expect(result.ok, `Expected rejection for ${JSON.stringify(p)}`).toBe(false);
    }
  });
});

describe('Wave 3 · Slice 3A — Immutable Security Core & L1-L4 Classification', () => {
  const securityCoreSamples = [
    'apps/gateway/src/owner-auth.ts',
    'apps/gateway/src/feishu-webhook.ts',
    'apps/gateway/src/webhook-verify.ts',
    'apps/gateway/src/http-utils.ts',
    'apps/brain/src/http-utils.ts',
    'apps/brain/src/tools/mcp-endpoint-guard.ts',
    'apps/brain/src/tools/mcp-plugin.ts',
    'apps/brain/src/tools/remote-task-plugin.ts',
    'apps/brain/src/tools/ssrf-guard.ts',
    'apps/mcp-host/src/browser-policy.ts',
    'apps/mcp-host/src/browser-runner.ts',
    'apps/mcp-host/src/coding-runner.ts',
    'apps/mcp-host/src/durable-driver.ts',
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
    'deploy/mcp-host/agentgateway.yaml',
    'deploy/mcp-host/docker-compose.yml',
    'apps/brain/src/security.ts',
    'apps/brain/src/self-evo-guard.ts',
    'apps/brain/src/self-evo-orchestrator.ts',
    'packages/protocol/src/self-evo.ts',
    'apps/brain/src/session-monitor.ts',
    'apps/brain/src/brain-core.ts',
    'tests/architecture/invariants.test.ts',
  ];

  it('blocks every Immutable Security Core path including obfuscated variants', () => {
    expect(IMMUTABLE_SECURITY_CORE_RULES.length).toBeGreaterThanOrEqual(17);

    for (const p of securityCoreSamples) {
      expect(findProtectedSecurityCoreHits([p]), p).toEqual([p]);
      expect(classifySelfEvoTier([p]), p).toBe('L4');
    }

    // Leading ./ and Windows separators still hit security core
    expect(findProtectedSecurityCoreHits(['./apps/brain/src/security.ts'])).toEqual([
      'apps/brain/src/security.ts',
    ]);
    expect(findProtectedSecurityCoreHits(['apps\\brain\\src\\security.ts'])).toEqual([
      'apps/brain/src/security.ts',
    ]);
    expect(classifySelfEvoTier(['./apps/brain/src/security.ts'])).toBe('L4');

    // Invalid/traversal paths count as blocked hits (fail-closed)
    expect(findProtectedSecurityCoreHits(['../apps/brain/src/actions.ts'])).toEqual([
      '../apps/brain/src/actions.ts',
    ]);
    expect(findProtectedSecurityCoreHits(['C:\\secret.txt'])).toEqual(['C:\\secret.txt']);
    expect(findProtectedSecurityCoreHits(['docs/a.md\0'])).toEqual(['docs/a.md\0']);
  });

  it('AUD-03: every previously missing security-critical file is protected as L4 and blocks proposals', () => {
    const aud03ProtectedFiles = [
      'apps/brain/src/http-server.ts',
      'apps/brain/src/tools/composite-registry.ts',
      'apps/mcp-host/src/auth.ts',
      'apps/mcp-host/src/coding-verifier.ts',
      'apps/mcp-host/src/coding-verifier-main.ts',
      'apps/mcp-host/src/__tests__/coding-verifier.test.ts',
      'apps/mcp-host/src/coding-project.ts',
      'apps/model-gateway/src/auth.ts',
      'apps/model-gateway/src/server.ts',
      'apps/gateway/src/gateway-server.ts',
    ];

    for (const p of aud03ProtectedFiles) {
      expect(findProtectedSecurityCoreHits([p]), p).toEqual([p]);
      expect(classifySelfEvoTier([p]), p).toBe('L4');
      const gate = assertSelfEvoDiffAllowed([p], 'L4', [p]);
      expect(gate.allowed, p).toBe(false);
      expect(gate.actualTier, p).toBe('L4');
      expect(gate.blockedPaths, p).toEqual([p]);
    }
  });

  it('classifies L1, L2, L3, and L4 paths accurately', () => {
    // L1
    expect(classifySelfEvoTier(['docs/CURRENT_STATE.md'])).toBe('L1');
    expect(classifySelfEvoTier(['soul/persona.md', 'devlog/2026-12-14.md'])).toBe('L1');
    expect(classifySelfEvoTier(['tests/eval/fixtures/case-01.json'])).toBe('L1');

    // L2
    expect(classifySelfEvoTier(['apps/brain/src/fts-tokenizer.ts'])).toBe('L2');
    expect(classifySelfEvoTier(['packages/memory/src/index.ts'])).toBe('L2');
    expect(classifySelfEvoTier(['scripts/verify.ts'])).toBe('L2');
    expect(classifySelfEvoTier(['tests/eval/platform/platform.test.ts'])).toBe('L2');
    expect(
      classifySelfEvoTier(['docs/CURRENT_STATE.md', 'apps/brain/src/fts-tokenizer.ts']),
    ).toBe('L2');

    // L3
    expect(classifySelfEvoTier(['packages/protocol/src/agent-session.ts'])).toBe('L3');
    expect(classifySelfEvoTier(['package.json'])).toBe('L3');
    expect(classifySelfEvoTier(['pnpm-lock.yaml'])).toBe('L3');
    expect(classifySelfEvoTier(['pnpm-workspace.yaml'])).toBe('L3');
    expect(classifySelfEvoTier(['apps/brain/src/brain-store.ts'])).toBe('L3');
    expect(classifySelfEvoTier(['deploy/mcp-host/coding-sandbox.Dockerfile'])).toBe('L3');
    // Unknown root/other paths fail closed to L3
    expect(classifySelfEvoTier(['README.md'])).toBe('L3');
    expect(classifySelfEvoTier(['.github/workflows/ci.yml'])).toBe('L3');

    // L4
    expect(classifySelfEvoTier([])).toBe('L4');
    expect(classifySelfEvoTier(['../escape.ts'])).toBe('L4');
    expect(classifySelfEvoTier(['apps/any-future-app/tsconfig.json'])).toBe('L4');
    expect(classifySelfEvoTier(['vitest.config.mjs'])).toBe('L4');
    expect(
      classifySelfEvoTier(['docs/CURRENT_STATE.md', 'apps/brain/src/security.ts']),
    ).toBe('L4');
  });
});

describe('Wave 3 · Slice 3A — Diff Tier-Escalation Gate', () => {
  it('allows diffs within or below approvedTier', () => {
    expect(
      assertSelfEvoDiffAllowed(
        ['docs/CURRENT_STATE.md'],
        'L1',
        ['docs/CURRENT_STATE.md'],
      ),
    ).toEqual({
      allowed: true,
      actualTier: 'L1',
      blockedPaths: [],
    });

    expect(
      assertSelfEvoDiffAllowed(
        ['docs/CURRENT_STATE.md'],
        'L2',
        ['docs/CURRENT_STATE.md'],
      ),
    ).toEqual({
      allowed: true,
      actualTier: 'L1',
      blockedPaths: [],
    });

    expect(
      assertSelfEvoDiffAllowed(
        ['apps/brain/src/fts-tokenizer.ts'],
        'L2',
        ['apps/brain/src/fts-tokenizer.ts'],
      ),
    ).toEqual({
      allowed: true,
      actualTier: 'L2',
      blockedPaths: [],
    });

    expect(
      assertSelfEvoDiffAllowed(
        ['packages/protocol/src/agent-session.ts'],
        'L3',
        ['packages/protocol/src/agent-session.ts'],
      ),
    ).toEqual({
      allowed: true,
      actualTier: 'L3',
      blockedPaths: [],
    });
  });

  it('blocks tier escalation, empty diffs, traversal paths, and L4 hard-blocks', () => {
    // L1 approved rejecting L2 diff
    const escL2 = assertSelfEvoDiffAllowed(
      ['apps/brain/src/fts-tokenizer.ts'],
      'L1',
      ['apps/brain/src/fts-tokenizer.ts'],
    );
    expect(escL2.allowed).toBe(false);
    expect(escL2.actualTier).toBe('L2');
    expect(escL2.blockedPaths).toEqual([]);
    expect(escL2.reason).toBeTruthy();

    // L1 approved rejecting L4 diff
    const escL4 = assertSelfEvoDiffAllowed(
      ['./apps/brain/src/security.ts'],
      'L1',
      ['./apps/brain/src/security.ts'],
    );
    expect(escL4.allowed).toBe(false);
    expect(escL4.actualTier).toBe('L4');
    expect(escL4.blockedPaths).toEqual(['apps/brain/src/security.ts']);

    // L2 approved rejecting L3 diff
    const escL3 = assertSelfEvoDiffAllowed(
      ['apps/brain/src/brain-store.ts'],
      'L2',
      ['apps/brain/src/brain-store.ts'],
    );
    expect(escL3.allowed).toBe(false);
    expect(escL3.actualTier).toBe('L3');

    // L4 is hard-blocked even if approvedTier is L4
    const hardBlockL4 = assertSelfEvoDiffAllowed(
      ['apps/brain/src/brain-core.ts'],
      'L4',
      ['apps/brain/src/brain-core.ts'],
    );
    expect(hardBlockL4.allowed).toBe(false);
    expect(hardBlockL4.actualTier).toBe('L4');
    expect(hardBlockL4.blockedPaths).toEqual(['apps/brain/src/brain-core.ts']);

    // Empty diff blocked
    const emptyDiff = assertSelfEvoDiffAllowed([], 'L3', []);
    expect(emptyDiff.allowed).toBe(false);
    expect(emptyDiff.actualTier).toBe('L4');

    // Traversal attack blocked
    const traversal = assertSelfEvoDiffAllowed(
      ['../apps/brain/src/actions.ts'],
      'L3',
      ['../apps/brain/src/actions.ts'],
    );
    expect(traversal.allowed).toBe(false);
    expect(traversal.actualTier).toBe('L4');
    expect(traversal.blockedPaths).toEqual(['../apps/brain/src/actions.ts']);
  });
});

describe('Wave 3 · Slice 3A — Approved targetPaths scope gate', () => {
  it.each([
    {
      name: 'exact file target',
      targetPaths: ['docs/CURRENT_STATE.md'],
      changedPaths: ['docs/CURRENT_STATE.md'],
    },
    {
      name: 'directory target with a descendant',
      targetPaths: ['apps/brain'],
      changedPaths: ['apps/brain/src/fts-tokenizer.ts'],
    },
    {
      name: 'leading ./ and redundant separators',
      targetPaths: ['./docs/'],
      changedPaths: ['docs//./CURRENT_STATE.md'],
    },
    {
      name: 'Windows backslashes and repeated separators',
      targetPaths: ['apps\\brain'],
      changedPaths: ['apps\\brain\\\\src\\fts-tokenizer.ts'],
    },
    {
      name: 'one of multiple approved targets',
      targetPaths: ['docs/CURRENT_STATE.md', 'apps/brain'],
      changedPaths: ['apps/brain/src/fts-tokenizer.ts'],
    },
  ])('allows $name after repository-path normalization', ({ targetPaths, changedPaths }) => {
    const result = assertSelfEvoDiffAllowed(changedPaths, 'L3', targetPaths);
    expect(result.allowed, result.reason).toBe(true);
    expect(result.targetScopeRejected).toBeUndefined();
  });

  it.each([
    {
      name: 'empty target list',
      targetPaths: [],
      changedPaths: ['docs/CURRENT_STATE.md'],
    },
    {
      name: 'empty target path',
      targetPaths: [''],
      changedPaths: ['docs/CURRENT_STATE.md'],
    },
    {
      name: 'target traversal',
      targetPaths: ['../docs/CURRENT_STATE.md'],
      changedPaths: ['docs/CURRENT_STATE.md'],
    },
    {
      name: 'absolute target path',
      targetPaths: ['/etc/passwd'],
      changedPaths: ['docs/CURRENT_STATE.md'],
    },
    {
      name: 'one invalid target among otherwise valid targets',
      targetPaths: ['docs/CURRENT_STATE.md', '../outside'],
      changedPaths: ['docs/CURRENT_STATE.md'],
    },
    {
      name: 'file target does not cover a sibling file',
      targetPaths: ['docs/CURRENT_STATE.md'],
      changedPaths: ['docs/OTHER.md'],
    },
    {
      name: 'path case differs',
      targetPaths: ['docs/CURRENT_STATE.md'],
      changedPaths: ['docs/current_state.md'],
    },
    {
      name: 'directory sibling shares a string prefix',
      targetPaths: ['apps/brain'],
      changedPaths: ['apps/brain-evil/src/fts-tokenizer.ts'],
    },
  ])('rejects $name as a target-scope violation', ({ targetPaths, changedPaths }) => {
    const result = assertSelfEvoDiffAllowed(changedPaths, 'L3', targetPaths);
    expect(result.allowed).toBe(false);
    expect(result.targetScopeRejected).toBe(true);
    expect(result.reason).toBeTruthy();
  });

  it.each([
    '',
    '../docs/CURRENT_STATE.md',
    'docs/../../etc/passwd',
    '/etc/passwd',
    'C:\\Neeko-project\\docs\\CURRENT_STATE.md',
    '\\\\server\\share\\docs\\CURRENT_STATE.md',
  ])('rejects invalid changed path %j through the existing L4 fail-closed gate', (changedPath) => {
    const result = assertSelfEvoDiffAllowed(
      [changedPath],
      'L3',
      ['docs/CURRENT_STATE.md'],
    );
    expect(result.allowed).toBe(false);
    expect(result.actualTier).toBe('L4');
    expect(result.reason).toContain('Immutable Security Core or invalid paths');
    expect(result.targetScopeRejected).toBeUndefined();
  });

  it('fails closed when whitespace alters target or changed path identity', () => {
    const exact = 'docs/CURRENT_STATE.md';
    const changedWithLeadingSpace = assertSelfEvoDiffAllowed(
      [` ${exact}`],
      'L3',
      [exact],
    );
    const targetWithLeadingSpace = assertSelfEvoDiffAllowed(
      [exact],
      'L3',
      [` ${exact}`],
    );
    const changedWithTrailingNewline = assertSelfEvoDiffAllowed(
      [`${exact}\n`],
      'L3',
      [exact],
    );

    expect(changedWithLeadingSpace.allowed).toBe(false);
    expect(targetWithLeadingSpace.allowed).toBe(false);
    expect(changedWithTrailingNewline.allowed).toBe(false);
  });

  it('rejects an empty changed list before target validation', () => {
    const result = assertSelfEvoDiffAllowed([], 'L3', ['docs/CURRENT_STATE.md']);
    expect(result.allowed).toBe(false);
    expect(result.actualTier).toBe('L4');
    expect(result.reason).toBe('Diff contains no changed paths');
    expect(result.targetScopeRejected).toBeUndefined();
  });

  it('preserves legacy empty-diff, L4, and tier error precedence over target scope', () => {
    const emptyDiff = assertSelfEvoDiffAllowed([], 'L3', []);
    expect(emptyDiff.reason).toBe('Diff contains no changed paths');

    const protectedPath = assertSelfEvoDiffAllowed(
      ['apps/gateway/src/owner-auth.ts'],
      'L4',
      ['docs/CURRENT_STATE.md'],
    );
    expect(protectedPath.reason).toContain('Immutable Security Core');
    expect(protectedPath.targetScopeRejected).toBeUndefined();

    const tierEscalation = assertSelfEvoDiffAllowed(
      ['apps/brain/src/fts-tokenizer.ts'],
      'L1',
      ['docs/CURRENT_STATE.md'],
    );
    expect(tierEscalation.reason).toBe('Diff tier L2 exceeds approved tier L1');
    expect(tierEscalation.targetScopeRejected).toBeUndefined();
  });
});
