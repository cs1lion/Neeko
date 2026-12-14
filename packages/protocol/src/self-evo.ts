import { z } from 'zod';

/**
 * Wave 3 · Slice 3A — Self-Evolution Protocol Schemas & State Machine.
 *
 * Pure schema + helper definitions only: zero network I/O, zero FS I/O,
 * zero telemetry imports, and zero AI vendor SDK imports.
 */

export const SelfEvoStateSchema = z.enum([
  'DETECTED',
  'PROPOSED',
  'DEV_RUNNING',
  'PR_OPEN',
  'MERGED',
  'DEPLOYED_VERIFIED',
  'ABORTED',
]);
export type SelfEvoState = z.infer<typeof SelfEvoStateSchema>;

export const TERMINAL_SELF_EVO_STATES: ReadonlySet<SelfEvoState> = new Set([
  'DEPLOYED_VERIFIED',
  'ABORTED',
]);

export function isTerminalSelfEvoState(state: SelfEvoState): boolean {
  return TERMINAL_SELF_EVO_STATES.has(state);
}

export const SELF_EVO_ALLOWED_TRANSITIONS: Readonly<
  Record<SelfEvoState, readonly SelfEvoState[]>
> = {
  DETECTED: ['PROPOSED', 'ABORTED'],
  PROPOSED: ['DEV_RUNNING', 'ABORTED'],
  DEV_RUNNING: ['PR_OPEN', 'ABORTED'],
  PR_OPEN: ['MERGED', 'ABORTED'],
  MERGED: ['DEPLOYED_VERIFIED', 'ABORTED'],
  DEPLOYED_VERIFIED: [],
  ABORTED: [],
};

export function canTransitionSelfEvoState(from: SelfEvoState, to: SelfEvoState): boolean {
  return SELF_EVO_ALLOWED_TRANSITIONS[from].includes(to);
}

export const SelfEvoTierSchema = z.enum(['L1', 'L2', 'L3', 'L4']);
export type SelfEvoTier = z.infer<typeof SelfEvoTierSchema>;

export const SelfEvoSignalSourceSchema = z.enum([
  'owner_instruction',
  'telemetry_aggregate',
  'external_email',
  'external_web',
  'external_github',
  'mcp_payload',
  'browser_payload',
]);
export type SelfEvoSignalSource = z.infer<typeof SelfEvoSignalSourceSchema>;

export const SelfEvoTrustLevelSchema = z.enum([
  'owner_trusted',
  'system_aggregate',
  'untrusted',
]);
export type SelfEvoTrustLevel = z.infer<typeof SelfEvoTrustLevelSchema>;

export const SelfEvoTriggerInputSchema = z.object({
  source: SelfEvoSignalSourceSchema,
  trustLevel: SelfEvoTrustLevelSchema,
  tainted: z.boolean(),
  anonymized: z.boolean().optional(),
  summary: z.string().min(1),
  metricKey: z.string().optional(),
});
export type SelfEvoTriggerInput = z.infer<typeof SelfEvoTriggerInputSchema>;

export const SelfEvoFuseConfigSchema = z.object({
  perRunMaxUsdMicros: z.number().int().positive(),
  dailyMaxUsdMicros: z.number().int().positive(),
  maxConcurrentSelfDev: z.number().int().min(1).default(1),
  maxOpenPrs: z.number().int().min(1).default(2),
  failureCooldownMs: z.number().int().min(0).default(30 * 60_000),
});
export type SelfEvoFuseConfig = z.infer<typeof SelfEvoFuseConfigSchema>;

export const SelfEvoRunRecordSchema = z.object({
  runId: z.string().min(1),
  state: SelfEvoStateSchema,
  tier: SelfEvoTierSchema,
  title: z.string(),
  summary: z.string(),
  triggerSource: SelfEvoSignalSourceSchema,
  targetPaths: z.array(z.string()),
  branchName: z.string().nullable(),
  worktreePath: z.string().nullable(),
  jobId: z.string().nullable(),
  approvalId: z.string().nullable(),
  ownerApproved: z.boolean(),
  prNumber: z.number().int().nullable(),
  prUrl: z.string().nullable(),
  costUsdMicros: z.number().int().min(0),
  abortReason: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  endedAt: z.string().nullable(),
});
export type SelfEvoRunRecord = z.infer<typeof SelfEvoRunRecordSchema>;
