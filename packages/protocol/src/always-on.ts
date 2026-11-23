import { z } from 'zod';
import { EmotionMomentTypeSchema } from './emotion.js';

export const InboxEventSourceSchema = z.enum([
  'user_im',
  'voice_call_summary',
  'github',
  'email',
  'website',
  'timer',
  'system',
  'approval_decision',
  'call_response',
]);
export type InboxEventSource = z.infer<typeof InboxEventSourceSchema>;

export const TrustLevelSchema = z.enum(['trusted', 'untrusted']);
export type TrustLevel = z.infer<typeof TrustLevelSchema>;

export const InboxEventSchema = z.object({
  id: z.string().min(1),
  source: InboxEventSourceSchema,
  idempotencyKey: z.string().min(1),
  timestamp: z.string().datetime(),
  trustLevel: TrustLevelSchema,
  payload: z.record(z.string(), z.unknown()),
});
export type InboxEvent = z.infer<typeof InboxEventSchema>;

export const TimerStatusSchema = z.enum(['pending', 'fired', 'cancelled']);
export type TimerStatus = z.infer<typeof TimerStatusSchema>;

const BaseTimerFields = {
  id: z.string().min(1),
  label: z.string().min(1),
  status: TimerStatusSchema,
  createdAt: z.string().datetime(),
  payload: z.record(z.string(), z.unknown()).default({}),
};

export const FollowUpTimerSchema = z.object({
  ...BaseTimerFields,
  kind: z.literal('follow_up'),
  fireAt: z.string().datetime(),
});
export type FollowUpTimer = z.infer<typeof FollowUpTimerSchema>;

export const ScheduleTimerSchema = z.object({
  ...BaseTimerFields,
  kind: z.literal('schedule'),
  cron: z.string().min(5),
  timezone: z.string().min(1).default('UTC'),
  nextFireAt: z.string().datetime().optional(),
});
export type ScheduleTimer = z.infer<typeof ScheduleTimerSchema>;

export const TimerSchema = z.discriminatedUnion('kind', [
  FollowUpTimerSchema,
  ScheduleTimerSchema,
]);
export type Timer = z.infer<typeof TimerSchema>;

export const OutboxChannelSchema = z.enum(['im', 'call_invite', 'silent_log']);
export type OutboxChannel = z.infer<typeof OutboxChannelSchema>;

export const OutboxPrioritySchema = z.enum(['low', 'normal', 'high', 'urgent']);
export type OutboxPriority = z.infer<typeof OutboxPrioritySchema>;

export const OutboxMessageSchema = z.object({
  id: z.string().min(1),
  channel: OutboxChannelSchema,
  priority: OutboxPrioritySchema,
  content: z.string().min(1),
  suggestedMoment: EmotionMomentTypeSchema.nullable().optional(),
  createdAt: z.string().datetime(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type OutboxMessage = z.infer<typeof OutboxMessageSchema>;

export const ApprovalRiskLevelSchema = z.enum(['low', 'medium', 'high', 'critical']);
export type ApprovalRiskLevel = z.infer<typeof ApprovalRiskLevelSchema>;

export const ApprovalDecisionSchema = z.enum(['approved', 'rejected']);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ApprovalStatusSchema = z.enum([
  'pending',
  'executing',
  'executed',
  'rejected',
  'expired',
  'failed',
]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const DeferredApprovalSchema = z.object({
  id: z.string().min(1),
  actionType: z.string().min(1),
  target: z.string().min(1),
  summary: z.string().min(1),
  riskLevel: ApprovalRiskLevelSchema,
  status: ApprovalStatusSchema,
  requestedAt: z.string().datetime(),
  expiresAt: z.string().datetime().optional(),
  resolvedAt: z.string().datetime().optional(),
  executionSummary: z.string().optional(),
  executionError: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});
export type DeferredApproval = z.infer<typeof DeferredApprovalSchema>;

export const ToolFactSeveritySchema = z.enum(['info', 'warning', 'critical']);
export type ToolFactSeverity = z.infer<typeof ToolFactSeveritySchema>;

export const ToolFactSchema = z.object({
  factId: z.string().min(1),
  source: InboxEventSourceSchema,
  category: z.string().min(1),
  summary: z.string().min(1),
  severity: ToolFactSeveritySchema,
  details: z.record(z.string(), z.unknown()).default({}),
  untrusted: z.boolean(),
  injectionSuspected: z.boolean().default(false),
  timestamp: z.string().datetime(),
});
export type ToolFact = z.infer<typeof ToolFactSchema>;

export const CallOutcomeSchema = z.enum(['accepted', 'declined', 'missed']);
export type CallOutcome = z.infer<typeof CallOutcomeSchema>;

export const ActiveCallInviteSchema = z.object({
  callId: z.string().min(1),
  reason: z.string().min(1),
  content: z.string().min(1),
  priority: OutboxPrioritySchema,
  suggestedMoment: EmotionMomentTypeSchema.nullable().optional(),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type ActiveCallInvite = z.infer<typeof ActiveCallInviteSchema>;

export const MemorySummarySchema = z.object({
  diaryCount: z.number().int().nonnegative(),
  noteCount: z.number().int().nonnegative(),
  pendingApprovalCount: z.number().int().nonnegative(),
  lastDreamingDate: z.string().nullable(),
  lastDigestedAt: z.string().datetime().nullable(),
});
export type MemorySummary = z.infer<typeof MemorySummarySchema>;

export const SimulationScenarioSchema = z.enum([
  'important_email',
  'github_ci_failed',
  'late_night_commit',
  'nightly_dreaming',
  'proactive_call',
  'prompt_injection',
]);
export type SimulationScenario = z.infer<typeof SimulationScenarioSchema>;

export const SimulateEventRequestSchema = z.object({
  scenario: SimulationScenarioSchema,
  bypassCooldown: z.boolean().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});
export type SimulateEventRequest = z.infer<typeof SimulateEventRequestSchema>;
