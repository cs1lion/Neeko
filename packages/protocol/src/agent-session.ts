import { z } from 'zod';
import { RemoteTaskArtifactRefSchema } from './remote-task.js';

/**
 * Wave 2 · Slice 2A — Unified Agent Session & <2ms Projection Bus protocol.
 *
 * Pure schema + port definitions only: zero network I/O and zero AI vendor SDK imports.
 */

export const AgentSessionModeSchema = z.enum(['coding', 'research', 'browser', 'self_dev', 'media']);
export type AgentSessionMode = z.infer<typeof AgentSessionModeSchema>;

export const AgentSessionStatusSchema = z.enum([
  'queued',
  'running',
  'durable_sleep',
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
]);
export type AgentSessionStatus = z.infer<typeof AgentSessionStatusSchema>;

export const TERMINAL_AGENT_SESSION_STATUSES: ReadonlySet<AgentSessionStatus> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

export function isTerminalAgentSessionStatus(status: AgentSessionStatus): boolean {
  return TERMINAL_AGENT_SESSION_STATUSES.has(status);
}

export const AgentSessionRecordSchema = z.object({
  sessionId: z.string().min(1),
  jobId: z.string().min(1).nullable(),
  requestId: z.string().min(1),
  hostId: z.string().min(1),
  mode: AgentSessionModeSchema,
  status: AgentSessionStatusSchema,
  title: z.string(),
  summary: z.string(),
  worktreePath: z.string().nullable(),
  approvalId: z.string().nullable(),
  costUsdMicros: z.number().int().min(0),
  budgetUsdMicros: z.number().int().min(0).nullable(),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  artifactRefs: z.array(RemoteTaskArtifactRefSchema),
  errorMessage: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  endedAt: z.string().nullable(),
});
export type AgentSessionRecord = z.infer<typeof AgentSessionRecordSchema>;

export const ProjectionEventKindSchema = z.enum([
  'session.started',
  'session.progress',
  'session.sleeping',
  'session.waiting_approval',
  'session.completed',
  'session.failed',
  'session.cancelled',
  'hud.delta',
]);
export type ProjectionEventKind = z.infer<typeof ProjectionEventKindSchema>;

export const ProjectionEventSchema = z.object({
  seq: z.number().int().min(1),
  kind: ProjectionEventKindSchema,
  sessionId: z.string().min(1),
  mode: AgentSessionModeSchema,
  status: AgentSessionStatusSchema,
  summary: z.string(),
  costUsdMicros: z.number().int().min(0),
  approvalId: z.string().nullable().optional(),
  timestamp: z.string(),
  payload: z.record(z.unknown()).optional(),
});
export type ProjectionEvent = z.infer<typeof ProjectionEventSchema>;

export interface UnifiedProjectionBusPort {
  emit(event: Omit<ProjectionEvent, 'seq'>): ProjectionEvent;
  subscribe(listener: (event: ProjectionEvent) => void): () => void;
  listRecent(limit?: number): readonly ProjectionEvent[];
  latestSeq(): number;
}
