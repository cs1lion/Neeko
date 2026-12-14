export type VerificationPillar = 'chaos' | 'agent' | 'memory' | 'sync' | 'self_evo';

export type VerificationMode = 'deterministic_ci' | 'controlled_live';

export type GateOp = '>=' | '<=' | '==' | 'ratchet';

export type RatchetDirection = 'higher_is_better' | 'lower_is_better';

export type ScorecardVerdict = 'PASS' | 'REGRESSION' | 'FAIL';

export interface RatchetConfig {
  readonly direction: RatchetDirection;
  readonly tolerance?: number;
}

export interface MetricGateRule {
  readonly op: GateOp;
  readonly threshold: number;
  readonly direction?: RatchetDirection;
  readonly tolerance?: number;
  readonly ratchet?: RatchetConfig;
  readonly unit?: string;
}

export interface GateEvaluation {
  readonly metric: string;
  readonly op: GateOp;
  readonly threshold: number;
  readonly actual: number;
  readonly passed: boolean;
  readonly regressed: boolean;
  readonly detail: string;
}

export interface EvalCaseResult {
  readonly id: string;
  readonly scenario: string;
  readonly passed: boolean;
  readonly latencyMs: number;
  readonly detail: string;
  readonly traceId?: string;
}

export interface BaselineDiffEntry {
  readonly baseline: number | null;
  readonly actual: number;
  readonly delta: number | null;
}

export interface SuiteRunOutput {
  readonly pillar: VerificationPillar;
  readonly metrics: Readonly<Record<string, number>>;
  readonly gates: Readonly<Record<string, MetricGateRule>>;
  readonly cases: readonly EvalCaseResult[];
  readonly estimatedUsd?: number;
  readonly notes?: readonly string[];
}

export interface VerificationScorecard {
  readonly runId: string;
  readonly timestamp: string;
  readonly pillar: VerificationPillar;
  readonly mode: VerificationMode;
  readonly verdict: ScorecardVerdict;
  readonly durationMs: number;
  readonly estimatedUsd: number;
  readonly metrics: Readonly<Record<string, number>>;
  readonly gateEvaluations: readonly GateEvaluation[];
  readonly baselineDiff: Readonly<Record<string, BaselineDiffEntry>>;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly cases: readonly EvalCaseResult[];
  readonly notes?: readonly string[];
}

export interface BaselineFile {
  schemaVersion: number;
  updatedAt: string;
  chaos: Record<string, number>;
  agent: Record<string, number>;
  memory: Record<string, number>;
  sync: Record<string, number>;
  self_evo: Record<string, number>;
}

export interface EvalSuiteRunOptions {
  readonly mode: VerificationMode;
  readonly maxUsd: number;
}

export interface EvalSuite {
  readonly pillar: VerificationPillar;
  run(opts: EvalSuiteRunOptions): Promise<SuiteRunOutput>;
}

/**
 * Reserved optional metric hooks for upcoming Text / Voice / 3D Avatar / HUD
 * Sync Orchestration (see docs/AGENT_BASE_BLUEPRINT.md §6).
 */
export interface ReservedSyncMetricHooks {
  /** Max allowed skew (ms) across synchronized text, voice audio, and 3D <act/> cues. */
  readonly text_voice_action_sync_skew_ms?: number;
  /** Consistency rate (0..1) between Brain Unified Projection Bus and client HUD state. */
  readonly session_hud_consistency_rate?: number;
}
