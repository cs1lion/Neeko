import type { SelfEvoTier, SelfEvoTriggerInput } from '@neeko/protocol';

/**
 * Wave 3 · Slice 3A — Pure Self-Evolution Governance & Security Core.
 *
 * Fail-closed path normalization, Immutable Security Core protection,
 * L1-L4 risk-tier classification, Taint Firewall, and diff escalation gate.
 */

/**
 * Control-plane actionType for L3 self-evo start approvals stored in
 * `deferred_approvals`. It is consumed only by `SelfEvoOrchestrator.startDevRun`
 * and must never enter the generic `approval_decision` -> action registry chain.
 */
export const SELF_EVO_START_APPROVAL_ACTION_TYPE = 'self_evo.start_dev_run';

export interface ImmutableSecurityCoreRule {
  readonly id: string;
  readonly category: string;
  readonly pattern: string;
  readonly matches: (normalizedPath: string) => boolean;
}

function exactPathMatcher(target: string): (normalizedPath: string) => boolean {
  const expected = target.toLowerCase();
  return (normalizedPath: string) => normalizedPath.toLowerCase() === expected;
}

export const IMMUTABLE_SECURITY_CORE_RULES: readonly ImmutableSecurityCoreRule[] = [
  // Auth / CSRF / Webhook verification / Internal tokens / MCP & remote-task guards.
  // Every rule must name a real file on disk (enforced by AST Rule 12).
  {
    id: 'gateway-owner-auth',
    category: 'auth-csrf',
    pattern: 'apps/gateway/src/owner-auth.ts',
    matches: exactPathMatcher('apps/gateway/src/owner-auth.ts'),
  },
  {
    id: 'gateway-feishu-webhook',
    category: 'auth-csrf',
    pattern: 'apps/gateway/src/feishu-webhook.ts',
    matches: exactPathMatcher('apps/gateway/src/feishu-webhook.ts'),
  },
  {
    id: 'gateway-webhook-verify',
    category: 'auth-csrf',
    pattern: 'apps/gateway/src/webhook-verify.ts',
    matches: exactPathMatcher('apps/gateway/src/webhook-verify.ts'),
  },
  {
    id: 'gateway-http-utils',
    category: 'auth-csrf',
    pattern: 'apps/gateway/src/http-utils.ts',
    matches: exactPathMatcher('apps/gateway/src/http-utils.ts'),
  },
  {
    id: 'gateway-gateway-server',
    category: 'auth-csrf',
    pattern: 'apps/gateway/src/gateway-server.ts',
    matches: exactPathMatcher('apps/gateway/src/gateway-server.ts'),
  },
  {
    id: 'model-gateway-auth',
    category: 'auth-csrf',
    pattern: 'apps/model-gateway/src/auth.ts',
    matches: exactPathMatcher('apps/model-gateway/src/auth.ts'),
  },
  {
    id: 'model-gateway-server',
    category: 'auth-csrf',
    pattern: 'apps/model-gateway/src/server.ts',
    matches: exactPathMatcher('apps/model-gateway/src/server.ts'),
  },
  {
    id: 'brain-http-utils',
    category: 'auth-csrf',
    pattern: 'apps/brain/src/http-utils.ts',
    matches: exactPathMatcher('apps/brain/src/http-utils.ts'),
  },
  {
    id: 'brain-http-server',
    category: 'auth-csrf',
    pattern: 'apps/brain/src/http-server.ts',
    matches: exactPathMatcher('apps/brain/src/http-server.ts'),
  },
  {
    id: 'brain-composite-registry',
    category: 'auth-csrf',
    pattern: 'apps/brain/src/tools/composite-registry.ts',
    matches: exactPathMatcher('apps/brain/src/tools/composite-registry.ts'),
  },
  {
    id: 'brain-mcp-endpoint-guard',
    category: 'auth-csrf',
    pattern: 'apps/brain/src/tools/mcp-endpoint-guard.ts',
    matches: exactPathMatcher('apps/brain/src/tools/mcp-endpoint-guard.ts'),
  },
  {
    id: 'brain-mcp-plugin',
    category: 'auth-csrf',
    pattern: 'apps/brain/src/tools/mcp-plugin.ts',
    matches: exactPathMatcher('apps/brain/src/tools/mcp-plugin.ts'),
  },
  {
    id: 'brain-remote-task-plugin',
    category: 'auth-csrf',
    pattern: 'apps/brain/src/tools/remote-task-plugin.ts',
    matches: exactPathMatcher('apps/brain/src/tools/remote-task-plugin.ts'),
  },

  // SSRF guard
  {
    id: 'brain-mcp-client',
    category: 'auth-csrf',
    pattern: 'apps/brain/src/tools/mcp-client.ts',
    matches: exactPathMatcher('apps/brain/src/tools/mcp-client.ts'),
  },
  {
    id: 'brain-remote-task-coordinator',
    category: 'auth-csrf',
    pattern: 'apps/brain/src/remote-task-coordinator.ts',
    matches: exactPathMatcher('apps/brain/src/remote-task-coordinator.ts'),
  },
  {
    id: 'brain-governed',
    category: 'self-evo-security',
    pattern: 'apps/brain/src/governed-brain.ts',
    matches: exactPathMatcher('apps/brain/src/governed-brain.ts'),
  },
  {
    id: 'brain-actions',
    category: 'self-evo-security',
    pattern: 'apps/brain/src/actions.ts',
    matches: exactPathMatcher('apps/brain/src/actions.ts'),
  },
  {
    id: 'brain-ssrf-guard',
    category: 'ssrf',
    pattern: 'apps/brain/src/tools/ssrf-guard.ts',
    matches: exactPathMatcher('apps/brain/src/tools/ssrf-guard.ts'),
  },

  // Browser policy / runner
  {
    id: 'mcp-host-auth',
    category: 'auth-csrf',
    pattern: 'apps/mcp-host/src/auth.ts',
    matches: exactPathMatcher('apps/mcp-host/src/auth.ts'),
  },
  {
    id: 'mcp-browser-policy',
    category: 'browser-security',
    pattern: 'apps/mcp-host/src/browser-policy.ts',
    matches: exactPathMatcher('apps/mcp-host/src/browser-policy.ts'),
  },
  {
    id: 'mcp-browser-runner',
    category: 'browser-security',
    pattern: 'apps/mcp-host/src/browser-runner.ts',
    matches: exactPathMatcher('apps/mcp-host/src/browser-runner.ts'),
  },

  // Egress / Child env sanitization
  {
    id: 'mcp-coding-runner',
    category: 'egress-env-sanitization',
    pattern: 'apps/mcp-host/src/coding-runner.ts',
    matches: exactPathMatcher('apps/mcp-host/src/coding-runner.ts'),
  },
  {
    id: 'mcp-coding-project',
    category: 'egress-env-sanitization',
    pattern: 'apps/mcp-host/src/coding-project.ts',
    matches: exactPathMatcher('apps/mcp-host/src/coding-project.ts'),
  },
  {
    id: 'mcp-coding-verifier',
    category: 'self-evo-security',
    pattern: 'apps/mcp-host/src/coding-verifier.ts',
    matches: exactPathMatcher('apps/mcp-host/src/coding-verifier.ts'),
  },
  {
    id: 'mcp-coding-verifier-main',
    category: 'self-evo-security',
    pattern: 'apps/mcp-host/src/coding-verifier-main.ts',
    matches: exactPathMatcher('apps/mcp-host/src/coding-verifier-main.ts'),
  },
  {
    id: 'mcp-coding-verifier-test',
    category: 'self-evo-security',
    pattern: 'apps/mcp-host/src/__tests__/coding-verifier.test.ts',
    matches: exactPathMatcher('apps/mcp-host/src/__tests__/coding-verifier.test.ts'),
  },
  {
    id: 'mcp-playwright-shim',
    category: 'browser-security',
    pattern: 'apps/mcp-host/src/playwright-shim.ts',
    matches: exactPathMatcher('apps/mcp-host/src/playwright-shim.ts'),
  },
  {
    id: 'mcp-durable-driver',
    category: 'egress-env-sanitization',
    pattern: 'apps/mcp-host/src/durable-driver.ts',
    matches: exactPathMatcher('apps/mcp-host/src/durable-driver.ts'),
  },
  {
    id: 'mcp-git-receipt',
    category: 'self-evo-security',
    pattern: 'apps/mcp-host/src/git-receipt.ts',
    matches: exactPathMatcher('apps/mcp-host/src/git-receipt.ts'),
  },
  {
    id: 'mcp-verification-runner',
    category: 'self-evo-security',
    pattern: 'apps/mcp-host/src/verification-runner.ts',
    matches: exactPathMatcher('apps/mcp-host/src/verification-runner.ts'),
  },
  {
    id: 'ci-check-hygiene',
    category: 'self-evo-security',
    pattern: 'scripts/ci/check-hygiene.mjs',
    matches: exactPathMatcher('scripts/ci/check-hygiene.mjs'),
  },
  {
    id: 'ci-run-typecheck',
    category: 'self-evo-security',
    pattern: 'scripts/ci/run-typecheck.mjs',
    matches: exactPathMatcher('scripts/ci/run-typecheck.mjs'),
  },
  {
    id: 'ci-verify-closure',
    category: 'self-evo-security',
    pattern: 'scripts/verify-closure.ts',
    matches: exactPathMatcher('scripts/verify-closure.ts'),
  },
  // Deterministic verification regression tests & compiler/test-runner configs (P0-B4b)
  {
    id: 'verify-test-brain-core',
    category: 'self-evo-security',
    pattern: 'apps/brain/src/__tests__/brain-core.test.ts',
    matches: exactPathMatcher('apps/brain/src/__tests__/brain-core.test.ts'),
  },
  {
    id: 'verify-test-governed-brain-redlines',
    category: 'self-evo-security',
    pattern: 'apps/brain/src/__tests__/governed-brain-redlines.test.ts',
    matches: exactPathMatcher('apps/brain/src/__tests__/governed-brain-redlines.test.ts'),
  },
  {
    id: 'verify-test-redacting-span-processor',
    category: 'self-evo-security',
    pattern: 'packages/telemetry/src/__tests__/redacting-span-processor.test.ts',
    matches: exactPathMatcher('packages/telemetry/src/__tests__/redacting-span-processor.test.ts'),
  },
  {
    id: 'verify-config-vitest',
    category: 'self-evo-security',
    pattern: 'vitest.config.ts',
    matches: exactPathMatcher('vitest.config.ts'),
  },
  {
    id: 'verify-tsconfig-base',
    category: 'self-evo-security',
    pattern: 'tsconfig.base.json',
    matches: exactPathMatcher('tsconfig.base.json'),
  },
  {
    id: 'verify-tsconfig-scripts',
    category: 'self-evo-security',
    pattern: 'tsconfig.scripts.json',
    matches: exactPathMatcher('tsconfig.scripts.json'),
  },
  {
    id: 'verify-tsconfig-tests',
    category: 'self-evo-security',
    pattern: 'tsconfig.tests.json',
    matches: exactPathMatcher('tsconfig.tests.json'),
  },
  {
    id: 'verify-tsconfig-apps-brain',
    category: 'self-evo-security',
    pattern: 'apps/brain/tsconfig.json',
    matches: exactPathMatcher('apps/brain/tsconfig.json'),
  },
  {
    id: 'verify-tsconfig-apps-client',
    category: 'self-evo-security',
    pattern: 'apps/client/tsconfig.json',
    matches: exactPathMatcher('apps/client/tsconfig.json'),
  },
  {
    id: 'verify-tsconfig-apps-gateway',
    category: 'self-evo-security',
    pattern: 'apps/gateway/tsconfig.json',
    matches: exactPathMatcher('apps/gateway/tsconfig.json'),
  },
  {
    id: 'verify-tsconfig-apps-mcp-host',
    category: 'self-evo-security',
    pattern: 'apps/mcp-host/tsconfig.json',
    matches: exactPathMatcher('apps/mcp-host/tsconfig.json'),
  },
  {
    id: 'verify-tsconfig-apps-rendering-lab',
    category: 'self-evo-security',
    pattern: 'apps/rendering-lab/tsconfig.json',
    matches: exactPathMatcher('apps/rendering-lab/tsconfig.json'),
  },
  {
    id: 'verify-tsconfig-apps-showcase',
    category: 'self-evo-security',
    pattern: 'apps/showcase/tsconfig.json',
    matches: exactPathMatcher('apps/showcase/tsconfig.json'),
  },
  {
    id: 'verify-tsconfig-packages-live2d',
    category: 'self-evo-security',
    pattern: 'packages/live2d/tsconfig.json',
    matches: exactPathMatcher('packages/live2d/tsconfig.json'),
  },
  {
    id: 'verify-tsconfig-packages-memory',
    category: 'self-evo-security',
    pattern: 'packages/memory/tsconfig.json',
    matches: exactPathMatcher('packages/memory/tsconfig.json'),
  },
  {
    id: 'verify-tsconfig-packages-protocol',
    category: 'self-evo-security',
    pattern: 'packages/protocol/tsconfig.json',
    matches: exactPathMatcher('packages/protocol/tsconfig.json'),
  },
  {
    id: 'verify-tsconfig-packages-rendering-core',
    category: 'self-evo-security',
    pattern: 'packages/rendering-core/tsconfig.json',
    matches: exactPathMatcher('packages/rendering-core/tsconfig.json'),
  },
  {
    id: 'verify-tsconfig-packages-telemetry',
    category: 'self-evo-security',
    pattern: 'packages/telemetry/tsconfig.json',
    matches: exactPathMatcher('packages/telemetry/tsconfig.json'),
  },
  {
    id: 'verify-tsconfig-packages-vrm-adapter',
    category: 'self-evo-security',
    pattern: 'packages/vrm-adapter/tsconfig.json',
    matches: exactPathMatcher('packages/vrm-adapter/tsconfig.json'),
  },
  {
    id: 'deploy-agentgateway',
    category: 'egress-env-sanitization',
    pattern: 'deploy/mcp-host/agentgateway.yaml',
    matches: exactPathMatcher('deploy/mcp-host/agentgateway.yaml'),
  },
  {
    id: 'deploy-docker-compose',
    category: 'egress-env-sanitization',
    pattern: 'deploy/mcp-host/docker-compose.yml',
    matches: exactPathMatcher('deploy/mcp-host/docker-compose.yml'),
  },

  // Taint Firewall & Self-Evo security
  {
    id: 'brain-security',
    category: 'self-evo-security',
    pattern: 'apps/brain/src/security.ts',
    matches: exactPathMatcher('apps/brain/src/security.ts'),
  },
  {
    id: 'brain-self-evo-guard',
    category: 'self-evo-security',
    pattern: 'apps/brain/src/self-evo-guard.ts',
    matches: exactPathMatcher('apps/brain/src/self-evo-guard.ts'),
  },
  {
    id: 'brain-self-evo-orchestrator',
    category: 'self-evo-security',
    pattern: 'apps/brain/src/self-evo-orchestrator.ts',
    matches: exactPathMatcher('apps/brain/src/self-evo-orchestrator.ts'),
  },
  {
    id: 'brain-self-evo-adapters',
    category: 'self-evo-security',
    pattern: 'apps/brain/src/self-evo-adapters.ts',
    matches: exactPathMatcher('apps/brain/src/self-evo-adapters.ts'),
  },
  {
    id: 'brain-dreaming-v2',
    category: 'self-evo-security',
    pattern: 'apps/brain/src/dreaming-v2.ts',
    matches: exactPathMatcher('apps/brain/src/dreaming-v2.ts'),
  },
  {
    id: 'brain-projection-subscribers',
    category: 'self-evo-security',
    pattern: 'apps/brain/src/projection-subscribers.ts',
    matches: exactPathMatcher('apps/brain/src/projection-subscribers.ts'),
  },
  {
    id: 'protocol-self-evo',
    category: 'self-evo-security',
    pattern: 'packages/protocol/src/self-evo.ts',
    matches: exactPathMatcher('packages/protocol/src/self-evo.ts'),
  },

  // USD / Token fuses
  {
    id: 'brain-session-monitor',
    category: 'cost-fuses',
    pattern: 'apps/brain/src/session-monitor.ts',
    matches: exactPathMatcher('apps/brain/src/session-monitor.ts'),
  },
  {
    id: 'brain-core',
    category: 'cost-fuses',
    pattern: 'apps/brain/src/brain-core.ts',
    matches: exactPathMatcher('apps/brain/src/brain-core.ts'),
  },

  // Architecture invariants
  {
    id: 'architecture-invariants',
    category: 'architecture-invariants',
    pattern: 'tests/architecture/invariants.test.ts',
    matches: exactPathMatcher('tests/architecture/invariants.test.ts'),
  },
];

export type NormalizeRepoPathResult =
  | { readonly ok: true; readonly normalized: string }
  | { readonly ok: false; readonly reason: string };

export function normalizeRepoPath(rawPath: string): NormalizeRepoPathResult {
  if (rawPath.includes('\0')) {
    return { ok: false, reason: 'Path contains null byte' };
  }

  if (rawPath.trim().length === 0) {
    return { ok: false, reason: 'Path is empty' };
  }
  // Never trim whitespace from path identity: " docs/security.ts" must not
  // normalize to the approved/protected "docs/security.ts". Interior spaces
  // remain valid; only surrounding whitespace is rejected fail-closed.
  if (rawPath !== rawPath.trim()) {
    return { ok: false, reason: 'Path must not have leading or trailing whitespace' };
  }

  const slashed = rawPath.replace(/\\/g, '/');

  if (slashed.startsWith('/')) {
    return { ok: false, reason: 'Absolute POSIX or UNC path is forbidden' };
  }

  if (/^[a-zA-Z]:/.test(slashed)) {
    return { ok: false, reason: 'Absolute Windows drive path is forbidden' };
  }

  const collapsed = slashed.replace(/\/+/g, '/');
  const rawSegments = collapsed.split('/');
  const cleanSegments: string[] = [];

  for (const seg of rawSegments) {
    if (seg === '..') {
      return { ok: false, reason: 'Path traversal segment ".." is forbidden' };
    }
    if (seg === '' || seg === '.') {
      continue;
    }
    // Windows/NTFS aliasing defenses (fail-closed):
    // - trailing dots/spaces are stripped by Win32 and alias the real file
    //   (`security.ts.` == `security.ts`, `.. ` == `..`);
    // - `:` enables alternate data streams / drive-relative syntax;
    // - `~N` enables 8.3 short-name aliases (`SECURI~1.TS`).
    if (/[. ]$/.test(seg)) {
      return {
        ok: false,
        reason: 'Path segment with trailing dot/space is forbidden (Windows path aliasing)',
      };
    }
    if (seg.includes(':')) {
      return {
        ok: false,
        reason: 'Path segment containing ":" is forbidden (Windows ADS/drive syntax)',
      };
    }
    if (/~\d/.test(seg)) {
      return { ok: false, reason: 'NTFS 8.3 short-name path segment is forbidden' };
    }
    if (/[\u0000-\u001f\u007f]/.test(seg)) {
      return { ok: false, reason: 'Path segment contains control characters' };
    }
    cleanSegments.push(seg);
  }

  if (cleanSegments.length === 0) {
    return { ok: false, reason: 'Path resolves to empty repository path' };
  }

  return { ok: true, normalized: cleanSegments.join('/') };
}

const PROTECTED_VERIFICATION_CONFIG_PATTERN =
  /(?:^|\/)(?:tsconfig(?:\.[^/]+)?\.json|vitest\.config\.[^/]+)$/i;

function matchesImmutableSecurityCore(normalizedPath: string): boolean {
  return (
    IMMUTABLE_SECURITY_CORE_RULES.some((rule) => rule.matches(normalizedPath)) ||
    PROTECTED_VERIFICATION_CONFIG_PATTERN.test(normalizedPath)
  );
}

export function findProtectedSecurityCoreHits(paths: readonly string[]): string[] {
  const hits: string[] = [];
  const seen = new Set<string>();

  for (const rawPath of paths) {
    const norm = normalizeRepoPath(rawPath);
    if (!norm.ok) {
      if (!seen.has(rawPath)) {
        seen.add(rawPath);
        hits.push(rawPath);
      }
      continue;
    }

    if (matchesImmutableSecurityCore(norm.normalized) && !seen.has(norm.normalized)) {
      seen.add(norm.normalized);
      hits.push(norm.normalized);
    }
  }

  return hits;
}

const TIER_RANK: Readonly<Record<SelfEvoTier, number>> = {
  L1: 1,
  L2: 2,
  L3: 3,
  L4: 4,
};

export function tierRank(tier: SelfEvoTier): number {
  return TIER_RANK[tier];
}

function classifySingleNormalizedPath(normalizedPath: string): SelfEvoTier {
  if (matchesImmutableSecurityCore(normalizedPath)) {
    return 'L4';
  }

  const lower = normalizedPath.toLowerCase();

  // L3: Cross-module schema/protocol/deps/deploy paths
  if (
    lower.startsWith('packages/protocol/') ||
    lower === 'package.json' ||
    lower.endsWith('/package.json') ||
    lower === 'pnpm-lock.yaml' ||
    lower === 'pnpm-workspace.yaml' ||
    lower === 'apps/brain/src/brain-store.ts' ||
    lower.startsWith('deploy/')
  ) {
    return 'L3';
  }

  // L1: Docs, soul, devlog, eval fixtures
  if (
    lower.startsWith('docs/') ||
    lower.startsWith('soul/') ||
    lower.startsWith('devlog/') ||
    lower.startsWith('tests/eval/fixtures/')
  ) {
    return 'L1';
  }

  // L2: Non-security app/package/script/test code
  if (
    lower.startsWith('apps/') ||
    lower.startsWith('packages/') ||
    lower.startsWith('scripts/') ||
    lower.startsWith('tests/')
  ) {
    return 'L2';
  }

  // Unknown root or other paths fail closed to L3
  return 'L3';
}

export function classifySelfEvoTier(paths: readonly string[]): SelfEvoTier {
  if (paths.length === 0) {
    return 'L4';
  }

  let highest: SelfEvoTier = 'L1';

  for (const rawPath of paths) {
    const norm = normalizeRepoPath(rawPath);
    if (!norm.ok) {
      return 'L4';
    }

    const tier = classifySingleNormalizedPath(norm.normalized);
    if (tier === 'L4') {
      return 'L4';
    }
    if (tierRank(tier) > tierRank(highest)) {
      highest = tier;
    }
  }

  return highest;
}

export interface TaintFirewallDecision {
  readonly allowed: boolean;
  readonly reason: string;
}

export function evaluateTaintFirewall(trigger: SelfEvoTriggerInput): TaintFirewallDecision {
  if (trigger.tainted) {
    return {
      allowed: false,
      reason: `Blocked: trigger from "${trigger.source}" is marked tainted`,
    };
  }

  if (trigger.source === 'owner_instruction' && trigger.trustLevel === 'owner_trusted') {
    return {
      allowed: true,
      reason: 'Allowed: untainted owner_trusted owner_instruction',
    };
  }

  if (trigger.source === 'telemetry_aggregate' && trigger.trustLevel === 'system_aggregate') {
    if (trigger.anonymized === true) {
      return {
        allowed: true,
        reason: 'Allowed: untainted anonymized system_aggregate telemetry_aggregate',
      };
    }
    return {
      allowed: false,
      reason: 'Blocked: telemetry_aggregate trigger must be explicitly anonymized',
    };
  }

  return {
    allowed: false,
    reason: `Blocked: trigger source "${trigger.source}" with trustLevel "${trigger.trustLevel}" is not permitted`,
  };
}

export interface SelfEvoDiffGateResult {
  readonly allowed: boolean;
  readonly actualTier: SelfEvoTier;
  readonly blockedPaths: readonly string[];
  readonly reason?: string;
  /** Distinguishes approved-target scope rejection from legacy security/tier failures. */
  readonly targetScopeRejected?: boolean;
}

export function assertSelfEvoDiffAllowed(
  changedPaths: readonly string[],
  approvedTier: SelfEvoTier,
  targetPaths: readonly string[],
): SelfEvoDiffGateResult {
  const blockedPaths = findProtectedSecurityCoreHits(changedPaths);
  const actualTier = classifySelfEvoTier(changedPaths);

  if (changedPaths.length === 0) {
    return {
      allowed: false,
      actualTier: 'L4',
      blockedPaths,
      reason: 'Diff contains no changed paths',
    };
  }

  if (actualTier === 'L4') {
    return {
      allowed: false,
      actualTier: 'L4',
      blockedPaths,
      reason: 'Diff touches Immutable Security Core or invalid paths (L4 hard-blocked)',
    };
  }

  if (tierRank(actualTier) > tierRank(approvedTier)) {
    return {
      allowed: false,
      actualTier,
      blockedPaths,
      reason: `Diff tier ${actualTier} exceeds approved tier ${approvedTier}`,
    };
  }

  // Approved-target scope is intentionally checked after the legacy empty/L4/
  // tier gates so their failure reasons and precedence remain unchanged.
  const rejectTargetScope = (reason: string): SelfEvoDiffGateResult => ({
    allowed: false,
    actualTier,
    blockedPaths,
    reason,
    targetScopeRejected: true,
  });

  if (targetPaths.length === 0) {
    return rejectTargetScope('Diff has no approved target paths');
  }

  const normalizedTargets: string[] = [];
  for (const rawTarget of targetPaths) {
    const target = normalizeRepoPath(rawTarget);
    if (!target.ok) {
      return rejectTargetScope(`Invalid target path "${rawTarget}": ${target.reason}`);
    }
    normalizedTargets.push(target.normalized);
  }

  for (const rawChanged of changedPaths) {
    const changed = normalizeRepoPath(rawChanged);
    if (!changed.ok) {
      return rejectTargetScope(`Invalid changed path "${rawChanged}": ${changed.reason}`);
    }

    const inTargetScope = normalizedTargets.some(
      (target) =>
        changed.normalized === target || changed.normalized.startsWith(`${target}/`),
    );
    if (!inTargetScope) {
      return rejectTargetScope(
        `Changed path "${changed.normalized}" is outside approved targetPaths`,
      );
    }
  }

  return {
    allowed: true,
    actualTier,
    blockedPaths: [],
  };
}
